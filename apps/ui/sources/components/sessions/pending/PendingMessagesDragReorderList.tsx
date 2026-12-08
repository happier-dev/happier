import * as React from 'react';
import { readableMessageText } from '@/components/sessions/transcript/messageDisplayText';
import { View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import type { PendingReorderInputV1 } from '@happier-dev/protocol/actions/listReorderAction';
import { entityDragScopesEqualV1, type EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';

import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { resolvePendingReorderIds } from '@/sync/domains/pending/pendingReorder';
import { resolvePendingMessagesPresentation, type PendingMessagePresentation } from './pendingMessageVisualState';
import { t } from '@/text';
import { VirtualizedList, type VirtualizedListProps, type VirtualizedListRef } from '@/components/ui/lists/virtualized';
import {
    EntityFlatReorderList, EntityFlatReorderRow, entityReorderPreview, entityReorderRefused,
    useEntityReorderAction, type EntityFlatReorderBinding,
} from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';

export type PendingMessagesDragReorderListProps = Readonly<{
    scope: EntityDragScopeV1 | null;
    sessionId: string;
    recipient: PendingReorderInputV1['recipient'];
    messages: ReadonlyArray<PendingMessage>;
    presentation?: ReturnType<typeof resolvePendingMessagesPresentation>;
    scroll: Pick<VirtualizedListProps<PendingMessagePresentation>, 'style' | 'contentContainerStyle' | 'drawDistance'
        | 'estimatedItemSize' | 'onLayout' | 'onScroll' | 'onContentSizeChange' | 'showsVerticalScrollIndicator'>;
    footer?: React.ReactElement;
    renderItem: (args: {
        message: PendingMessage;
        index: number;
        isDragging: boolean;
        renderDragHandle: (args: Readonly<{ children: React.ReactNode; testID?: string; accessibilityLabel?: string }>) => React.ReactNode;
    }) => React.ReactNode;
}>;

function durableId(message: PendingMessage): string { return message.localId ?? message.id; }
const pendingRowKey = (row: PendingMessagePresentation) => durableId(row.message);

/** The queue's recycler owns row geometry; the reorder realm retains the full eligible inventory. */
export const PendingMessagesDragReorderList = React.memo<PendingMessagesDragReorderListProps>((props) => {
    const executeReorder = useEntityReorderAction(props.scope);
    const presentation = React.useMemo(() => props.presentation ?? resolvePendingMessagesPresentation(props.messages),
        [props.presentation, props.messages]);
    const binding: EntityFlatReorderBinding = React.useMemo(() => {
        const { scope, sessionId, recipient, messages } = props;
        const reorderableIds = presentation.reorderableIds;
        const items = presentation.shownRows.filter(row => row.canReorder).map(({ message }) => ({ id: durableId(message), title: readableMessageText(String(message.displayText ?? message.text ?? ''), message.rawRecord?.meta) }));
        return {
            scope, kind: 'pending-input', items,
            getItem: id => scope && reorderableIds.has(id)
                ? { kind: 'pending-input', scope, address: { serverId: scope.serverId, sessionId }, localId: id } : null,
            getSourceId: item => item.kind === 'pending-input' && scope
                && entityDragScopesEqualV1(item.scope, scope)
                && item.address.serverId === scope.serverId && item.address.sessionId === sessionId
                && reorderableIds.has(item.localId)
                ? item.localId : null,
            resolve: (sourceId, position) => {
                if (!scope) return entityReorderRefused('pending_reorder_unavailable');
                if (!reorderableIds.has(sourceId) || (position.anchorId !== null && !reorderableIds.has(position.anchorId))) {
                    return entityReorderRefused('pending_reorder_unavailable');
                }
                const input = { scope, sessionId, recipient, sourceId, position };
                const order = resolvePendingReorderIds(messages, input);
                if (!order) return entityReorderRefused('pending_reorder_stale');
                const eligibleIds = new Set(order);
                const current = messages.filter(message => eligibleIds.has(durableId(message)));
                if (order.every((id, index) => current[index] && durableId(current[index]!) === id)) return entityReorderRefused('same-position');
                return { status: 'allowed', effect: { actionId: 'session.pending.reorder', input,
                    preview: entityReorderPreview(position, items) } };
            },
            execute: effect => scope ? executeReorder(effect)
                : Promise.resolve({ status: 'refused', reason: { code: 'pending_reorder_unavailable', message: t('entityDragDrop.reasons.gone') } }),
        };
    }, [props.scope, props.sessionId, props.recipient, props.messages, presentation, executeReorder]);
    const listRef = React.useRef<VirtualizedListRef | null>(null);
    const offsetY = useSharedValue(0);
    const contentHeight = useSharedValue(0);
    const scrollMetrics = React.useMemo(() => ({ offsetY, contentHeight }), [offsetY, contentHeight]);
    const scrollToOffset = React.useCallback((offset: number) => {
        void listRef.current?.scrollToOffset({ offset, animated: false });
    }, []);
    const { onScroll: notifyScroll, onContentSizeChange: notifyContentSize } = props.scroll;
    const onScroll = React.useCallback<NonNullable<typeof notifyScroll>>(event => {
        offsetY.value = event.nativeEvent.contentOffset.y;
        notifyScroll?.(event);
    }, [offsetY, notifyScroll]);
    const onContentSizeChange = React.useCallback((width: number, height: number) => {
        contentHeight.value = height;
        notifyContentSize?.(width, height);
    }, [contentHeight, notifyContentSize]);
    const itemsById = React.useMemo(() => new Map(presentation.shownRows.map(row => [pendingRowKey(row), row])), [presentation]);

    return (
        <EntityFlatReorderList binding={binding} testID="pendingMessages.reorder"
            scrollRef={listRef} scrollMetrics={scrollMetrics} onScrollToOffset={scrollToOffset}>
            {({ order, retainedItemKeys, organizeControl }) => {
                const rows = presentation.shownRows;
                // Ineligible rows keep their normal positions while the saved order catches up.
                const data = order.length === rows.length && order.some((id, index) => id !== pendingRowKey(rows[index]!))
                    ? order.map(id => itemsById.get(id)!) : rows;
                return <VirtualizedList
                    {...props.scroll}
                    ref={listRef}
                    testID="pendingMessages.scroll"
                    nestedScrollEnabled
                    scrollEventThrottle={16}
                    data={data}
                    keyExtractor={pendingRowKey}
                    retainedItemKeys={retainedItemKeys}
                    recycleItems={false}
                    onScroll={onScroll}
                    onContentSizeChange={onContentSizeChange}
                    ListFooterComponent={<>{organizeControl && <View style={{ alignSelf: 'flex-end' }}>{organizeControl}</View>}{props.footer}</>}
                    renderItem={({ item: { message, index, canReorder } }) => (
                        <EntityFlatReorderRow id={durableId(message)} reorderable={canReorder}>
                            {({ renderHandle, isDragging }) => props.renderItem({ message, index, isDragging,
                                renderDragHandle: args => renderHandle(args.testID) })}
                        </EntityFlatReorderRow>
                    )}
                />;
            }}
        </EntityFlatReorderList>
    );
});
