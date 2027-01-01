import * as React from 'react';
import { LegendList, type LegendListRef } from '@legendapp/list/react-native';

import type { NavigationListProps } from './NavigationList';
import type { TranscriptNavigationTimelineRow } from './buildTranscriptNavigationTimelineRows';

// React Native Web's FlatList ignores maintainVisibleContentPosition. Let Legend own
// measurement and restoration, including in browsers without CSS scroll anchoring.
export function NavigationList(props: NavigationListProps) {
    const listRef = React.useRef<LegendListRef | null>(null);
    const maintainPosition = React.useMemo(() => ({
        data: true,
        size: true,
        // A day heading can stay still while the turns below it move. At the top, show new turns.
        shouldRestorePosition: (row: TranscriptNavigationTimelineRow) =>
            row.kind === 'entry' && (listRef.current?.getScrollableNode()?.scrollTop ?? 0) > 0,
    }), []);

    return <LegendList ref={listRef} {...props} maintainVisibleContentPosition={maintainPosition} />;
}
