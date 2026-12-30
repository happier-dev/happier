import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Collection, type CollectionAnatomy, type CollectionProps } from '@happier-dev/plugin-ui';
import { PieceMark, useHappierCollection } from '@happier-dev/plugin-ui/presentation';

import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { Text } from '@/components/ui/text/Text';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';

import { groupWorkForBoard, type WorkBoardEntry } from './workBoardEntries';
import { describePieceForReaders, describePieceWork, useOpenWorkPiece, WorkPieceAgentMark } from './WorkPieceRow';
import type { WorkItem, WorkProjection } from './workProjection';

type FlowEntry = Extract<WorkBoardEntry, Readonly<{ item?: undefined }>>;

const keyOf = (entry: FlowEntry) => entry.key;
const passThroughScroller = (children: React.ReactNode) => <>{children}</>;
const SHOWN_AGENTS = 3;

/** Whatever waits stands after everything it waits for. */
function readFlowColumns(edges: WorkProjection['pieceDependencyEdges']): ReadonlyMap<string, number> {
    const before = new Map<string, string[]>();
    for (const { from, to } of edges) before.set(to, [...before.get(to) ?? [], from]);
    const columns = new Map<string, number>();
    const place = (key: string): number => {
        const known = columns.get(key);
        if (known !== undefined) return known;
        columns.set(key, 0);
        const column = Math.max(-1, ...(before.get(key) ?? []).map(place)) + 1;
        columns.set(key, column);
        return column;
    };
    for (const { from, to } of edges) { place(from); place(to); }
    return columns;
}

/** What waits for what: only the pieces with something before or after them, and one sentence for the others. */
export const SessionWorkFlow = React.memo(function SessionWorkFlow(props: Readonly<{
    projection: WorkProjection; onOpenItem: (item: WorkItem) => void;
}>) {
    const { projection } = props;
    const { pieceDependencyEdges: edges } = projection;
    const theme = useWorkTheme();
    const columns = React.useMemo(() => readFlowColumns(edges), [edges]);
    // An unchanged piece keeps its entry, so one helper's news redraws one card.
    const previous = React.useRef<readonly WorkBoardEntry[] | undefined>(undefined);
    const entries = React.useMemo(() => groupWorkForBoard(projection, 'work', previous.current), [projection]);
    React.useEffect(() => { previous.current = entries; }, [entries]);
    // First what others wait for: a phone draws no lines, so there the order alone says it.
    const items = React.useMemo(() => entries.filter((entry): entry is FlowEntry => entry.piece !== undefined && columns.has(entry.key))
        .sort((left, right) => columns.get(left.key)! - columns.get(right.key)!), [columns, entries]);
    const openPiece = useOpenWorkPiece(props.onOpenItem);
    const model = useHappierCollection<FlowEntry>({
        items, keyOf, selection: 'none', openKey: null, expandable: false,
        onOpenChange: key => {
            const entry = items.find(candidate => candidate.key === key);
            if (entry) openPiece(entry.piece, entry.workers);
        },
    });
    const anatomy = React.useMemo((): CollectionAnatomy<FlowEntry> => ({
        glyph: ({ group }) => <PieceMark state={group} size={14} theme={theme} />,
        columnTitles: { title: '' },
        title: ({ piece }) => piece.title,
        titleMeta: ({ piece, workers }) => workers.length === 0 ? null : <View style={styles.agents}>
            {workers.slice(0, SHOWN_AGENTS).map(worker => <WorkPieceAgentMark key={worker.key} piece={piece} worker={worker} size={16} />)}
        </View>,
        accessibilityLabel: ({ piece, workers }) => describePieceForReaders(piece, workers),
    }), [theme]);
    const flow = React.useMemo((): NonNullable<CollectionProps<FlowEntry>['flow']> => ({
        nodeForItem: ({ key }) => ({ column: columns.get(key) ?? 0 }),
        edges,
        renderSubtitle: ({ group, piece, workers }) => (
            <Text variant="meta" numberOfLines={1} style={styles.note}>{describePieceWork(piece, workers) ?? describePieceGroup(group)}</Text>
        ),
    }), [columns, edges]);
    const others = projection.pieces.length - items.length;
    return (
        <CoreCollectionScope renderPageScroller={passThroughScroller}>
            <Collection model={model} anatomy={anatomy} accessibilityLabel={t('sessionWork.view.flow')} presentation="flow" flow={flow}
                scroll="page" detail="none" minListWidth={240} minDetailWidth={0} preferredListRatio={1} testID="session-work-flow" />
            {others === 0 ? null : <Text variant="meta" style={[styles.note, styles.others]}>{t('sessionWork.pieces.waitForNothing', { count: others })}</Text>}
        </CoreCollectionScope>
    );
});

const styles = StyleSheet.create((theme) => ({
    agents: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    note: { color: theme.colors.text.secondary },
    others: { paddingHorizontal: theme.space.s16 },
}));
