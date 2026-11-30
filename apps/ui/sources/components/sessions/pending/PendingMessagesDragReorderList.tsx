import * as React from 'react';
import type { ScrollView } from 'react-native';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { ReorderableList, type ReorderableListProps } from '@/components/ui/reorderableList/ReorderableList';
import type { DragHapticsOutcome } from '@/components/ui/treeDragDrop/createDragHapticsSession';

export type PendingMessagesDragReorderListProps = Readonly<{
    messages: ReadonlyArray<PendingMessage>;
    longPressMs?: number;
    scrollRef?: React.RefObject<ScrollView | null>;
    onScrollToOffset?: ((y: number) => void) | null;
    viewportHeightPx?: number | null;
    scrollOffsetY?: number | null;
    onReorderIds?: ((ids: string[]) => DragHapticsOutcome | void | Promise<DragHapticsOutcome | void>) | null;
    renderItem: (args: {
        message: PendingMessage;
        index: number;
        isDragging: boolean;
        renderDragHandle: (args: Readonly<{ children: React.ReactNode; testID?: string; accessibilityLabel?: string }>) => React.ReactNode;
    }) => React.ReactNode;
}>;

export const PendingMessagesDragReorderList = React.memo<PendingMessagesDragReorderListProps>((props) => {
    const renderItem = React.useCallback<ReorderableListProps<PendingMessage>['renderItem']>(
        ({ item, ...args }) => props.renderItem({ ...args, message: item }),
        [props.renderItem],
    );
    return <ReorderableList {...props} items={props.messages} renderItem={renderItem} />;
});
