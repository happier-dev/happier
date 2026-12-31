import * as React from 'react';
import { FlatList, type StyleProp, type ViewStyle } from 'react-native';

import type { TranscriptNavigationTimelineRow } from './buildTranscriptNavigationTimelineRows';

export type NavigationListProps = Readonly<{
    data: readonly TranscriptNavigationTimelineRow[];
    renderItem: (row: { item: TranscriptNavigationTimelineRow; index: number }) => React.ReactElement;
    extraData: unknown;
    keyExtractor: (row: TranscriptNavigationTimelineRow) => string;
    style: StyleProp<ViewStyle>;
    contentContainerStyle: StyleProp<ViewStyle>;
    ListFooterComponent?: React.ReactElement | null;
}>;

const KEEP_READER_POSITION = Object.freeze({ minIndexForVisible: 0, autoscrollToTopThreshold: 1 });

export function NavigationList(props: NavigationListProps) {
    return (
        <FlatList
            {...props}
            keyboardShouldPersistTaps="handled"
            maintainVisibleContentPosition={KEEP_READER_POSITION}
            initialNumToRender={16}
            windowSize={7}
            removeClippedSubviews={false}
        />
    );
}
