import * as React from 'react';
import { ScrollView, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Collection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { PIECE_GROUP_ORDER, useHappierCollection, type HappierCollectionGrouping, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { SelectionListFilterChip } from '@/components/ui/selectionList/SelectionListFilterChips';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { t } from '@/text';

export type PieceGroupBoardEntry = Readonly<{ key: string; group: PieceGroup }>;
/** `stacked`: the groups under each other in a narrow pane; `tabs`: one group at a time on a phone; `columns`: beside each other. */
export type PieceGroupBoardLayout = 'stacked' | 'tabs' | 'columns';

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
/** A card's name stays readable from here on. */
const CARD_MIN_WIDTH_PX = 188;
/** A card with the space on both sides of it. */
const COLUMN_WIDTH_PX = CARD_MIN_WIDTH_PX + 24;
/** A few cards are seen at once under each other; from here on a phone shows one group at a time. */
const TABS_MIN = 7;

/**
 * Work as a Board, wherever it is shown (a Session's Work, the items of a Run): each entry in the group its owner
 * reports, in the one order every Board keeps. Long columns scroll by themselves and mount only the cards near their
 * window; the other layouts scroll with the page around them. Without room for every column, the empty ones go first.
 */
export function PieceGroupBoard<Entry extends PieceGroupBoardEntry>(props: Readonly<{
    entries: readonly Entry[];
    layout: PieceGroupBoardLayout;
    anatomy: CollectionAnatomy<Entry>;
    accessibilityLabel?: string;
    onOpen: (entry: Entry) => void;
    testID: string;
}>) {
    const { entries, onOpen } = props;
    const layout = props.layout === 'tabs' && entries.length < TABS_MIN ? 'stacked' : props.layout;
    const windowHeight = useWindowDimensions().height;
    const [width, setWidth] = React.useState<number | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const occupied = PIECE_GROUP_ORDER.filter((group) => entries.some((entry) => entry.group === group));
    const lasting = PIECE_GROUP_ORDER.filter((group) => LASTING_GROUPS.has(group) || occupied.includes(group));
    const keepsEmpty = layout === 'columns' && (width === null || lasting.length * COLUMN_WIDTH_PX <= width);
    const [chosenTab, setTab] = React.useState<PieceGroup | null>(null);
    const tab = layout !== 'tabs' ? null : chosenTab !== null && occupied.includes(chosenTab) ? chosenTab : occupied[0] ?? null;
    const shown = React.useMemo(() => tab === null ? entries : entries.filter((entry) => entry.group === tab), [entries, tab]);
    const shownGroups = (tab !== null ? [tab] : keepsEmpty ? lasting : occupied).join(' ');
    const groups = React.useMemo((): HappierCollectionGrouping<Entry> => ({
        axis: PIECE_GROUP_ORDER.filter((group) => shownGroups.split(' ').includes(group)).map((group) => ({
            key: group,
            title: describePieceGroup(group),
            tone: group === 'needs_you' ? 'attention' as const : group === 'failed' ? 'danger' as const : 'neutral' as const,
        })),
        groupOf,
        retainEmpty: keepsEmpty,
    }), [keepsEmpty, shownGroups]);
    const onOpenChange = React.useCallback((key: string | null) => {
        const entry = entries.find((candidate) => candidate.key === key);
        if (entry) onOpen(entry);
    }, [entries, onOpen]);
    const model = useHappierCollection({ items: shown, keyOf, groups, selection: 'none', openKey: null, onOpenChange });
    const height = React.useMemo(() => {
        if (layout !== 'columns') return undefined;
        const counts = new Map<PieceGroup, number>();
        for (const { group } of entries) counts.set(group, (counts.get(group) ?? 0) + 1);
        const longest = COLUMN_HEADER_PX + CARD_ESTIMATE_PX * Math.max(0, ...counts.values());
        const room = Math.max(COLUMN_MIN_PX, windowHeight - PAGE_CHROME_PX);
        return longest > room ? room : undefined;
    }, [entries, layout, windowHeight]);
    return (
        <CoreCollectionScope renderPageScroller={passThroughScroller}>
            {tab === null ? null : (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs} testID={`${props.testID}-tabs`}>
                    {occupied.map((group) => (
                        <SelectionListFilterChip key={group} filter={{
                            id: group,
                            label: describePieceGroup(group),
                            valueLabel: `${describePieceGroup(group)} ${entries.filter((entry) => entry.group === group).length}`,
                            selected: group === tab,
                            onToggle: () => setTab(group),
                            testID: `${props.testID}-tab:${group}`,
                        }} />
                    ))}
                </ScrollView>
            )}
            <View testID={`${props.testID}-scope`} onLayout={onLayout} style={[layout === 'columns' ? styles.columns : null, height === undefined ? null : { height }]}>
                <Collection
                    model={model}
                    anatomy={props.anatomy}
                    accessibilityLabel={props.accessibilityLabel ?? t('sessionWork.view.board')}
                    presentation="board"
                    boardLayout={layout === 'columns' ? 'columns' : 'stacked'}
                    {...(layout === 'columns' ? { minCardWidth: CARD_MIN_WIDTH_PX } : {})}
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

const styles = StyleSheet.create((theme) => ({
    tabs: { gap: theme.space.s6, paddingHorizontal: theme.space.s16 },
    // A Board's cards stand in from its edges: here they start where the page's text does and scroll out to its border.
    columns: { marginHorizontal: -theme.space.s16 },
}));
