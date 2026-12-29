import * as React from 'react';
import { useWindowDimensions, View } from 'react-native';
import { Collection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { PIECE_GROUP_ORDER, useHappierCollection, type HappierCollectionGrouping, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { t } from '@/text';

export type PieceGroupBoardEntry = Readonly<{ key: string; group: PieceGroup }>;
/** `stacked`: the groups under each other in a narrow pane; `columns`: beside each other, and one at a time on a phone. */
export type PieceGroupBoardLayout = 'stacked' | 'columns';

const keyOf = (entry: PieceGroupBoardEntry) => entry.key;
const groupOf = (entry: PieceGroupBoardEntry) => entry.group;
const passThroughScroller = (children: React.ReactNode) => <>{children}</>;
/** These keep their column while nobody is in them; the other groups have one only while there is something in it. */
const LASTING_GROUPS: ReadonlySet<PieceGroup> = new Set(['needs_you', 'working', 'waiting', 'done']);
/** About one card with its gap, and a column's name: only decides when columns begin to scroll by themselves. */
const CARD_ESTIMATE_PX = 96;
const COLUMN_HEADER_PX = 64;
/** What stays above long columns, so the page's own controls and the Board's column names are seen together. */
const PAGE_CHROME_PX = 190;
const COLUMN_MIN_PX = 360;

/**
 * Work as a Board, wherever it is shown (a Session's Work, the items of a Run): each entry in the group its owner
 * reports, in the one order every Board keeps. Long columns scroll by themselves and mount only the cards near their
 * window; `stacked` groups scroll with the page around them.
 */
export function PieceGroupBoard<Entry extends PieceGroupBoardEntry>(props: Readonly<{
    entries: readonly Entry[];
    layout: PieceGroupBoardLayout;
    anatomy: CollectionAnatomy<Entry>;
    accessibilityLabel?: string;
    onOpen: (entry: Entry) => void;
    testID: string;
}>) {
    const { entries, layout, onOpen } = props;
    const windowHeight = useWindowDimensions().height;
    const shownGroups = PIECE_GROUP_ORDER.filter((group) => (
        (layout === 'columns' && LASTING_GROUPS.has(group)) || entries.some((entry) => entry.group === group)
    )).join(' ');
    const groups = React.useMemo((): HappierCollectionGrouping<Entry> => ({
        axis: PIECE_GROUP_ORDER.filter((group) => shownGroups.split(' ').includes(group)).map((group) => ({
            key: group,
            title: describePieceGroup(group),
            tone: group === 'needs_you' ? 'attention' as const : 'neutral' as const,
        })),
        groupOf,
        retainEmpty: layout === 'columns',
    }), [layout, shownGroups]);
    const onOpenChange = React.useCallback((key: string | null) => {
        const entry = entries.find((candidate) => candidate.key === key);
        if (entry) onOpen(entry);
    }, [entries, onOpen]);
    const model = useHappierCollection({ items: entries, keyOf, groups, selection: 'none', openKey: null, onOpenChange });
    const height = React.useMemo(() => {
        if (layout === 'stacked') return undefined;
        const counts = new Map<PieceGroup, number>();
        for (const { group } of entries) counts.set(group, (counts.get(group) ?? 0) + 1);
        const longest = COLUMN_HEADER_PX + CARD_ESTIMATE_PX * Math.max(0, ...counts.values());
        const room = Math.max(COLUMN_MIN_PX, windowHeight - PAGE_CHROME_PX);
        return longest > room ? room : undefined;
    }, [entries, layout, windowHeight]);
    return (
        <CoreCollectionScope renderPageScroller={passThroughScroller}>
            <View testID={`${props.testID}-scope`} style={height === undefined ? null : { height }}>
                <Collection
                    model={model}
                    anatomy={props.anatomy}
                    accessibilityLabel={props.accessibilityLabel ?? t('sessionWork.view.board')}
                    presentation="board"
                    boardLayout={layout}
                    detail="none"
                    {...(height === undefined ? { scroll: 'page' as const } : {})}
                    minListWidth={240}
                    minDetailWidth={0}
                    preferredListRatio={1}
                    testID={props.testID}
                />
            </View>
        </CoreCollectionScope>
    );
}
